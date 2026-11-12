"""python cli.py DATASET_DIRECTORY --output results --epochs 3 --learning-rates .0001 .001 .01"""
import argparse
from pathlib import Path
from engine import run_experiment
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('dataset',type=Path);parser.add_argument('--output',required=True,type=Path)
parser.add_argument('--epochs',type=int,default=3);parser.add_argument('--seed',type=int,default=42)
parser.add_argument('--learning-rates',type=float,nargs='+',default=[.0001,.001,.01])
if __name__=='__main__':
    a=parser.parse_args()
    run_experiment(a.dataset,a.output,{'epochs':a.epochs,'seed':a.seed,'learningRates':a.learning_rates},lambda event:print(event,flush=True))
